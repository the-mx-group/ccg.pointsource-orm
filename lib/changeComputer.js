var objectDiff = require('deep-diff'),
    _ = require('lodash'),
    async = require('async'),
    FIELD_TYPES = require('./ormConstants').FIELD_TYPES;

var CHANGE_TYPES = {
    ARRAY: 'A',
    NEW: 'N',
    EDIT: 'E',
    DELETE: 'D'
}

/**
 * Collects the value attributes according to the passed in deltas.
 * Each delta contains a path.  The values attributes are walked according to the
 * path segments.  This is basically a poor mans xpath :-).  We are not dealing with
 * a document, so it must be a manual process
 * @param deltas
 * @private
 */
function computeChange(left, right, next) {

    async.series([
        function(callback){
            left.toJson(callback);
        },
        function(callback){
            right.toJson(callback);
        }
    ], function(err, results){
        if (err){
            return next(err);
        }
        var deltas = objectDiff(results[0], results[1]);
        var tasks = [];
        _.forEach(deltas, function (delta) {

            //var v = getValueObject(delta.path, self.values);
            var kind = delta.kind;
            if (kind === CHANGE_TYPES.ARRAY) {
                var itemModOp = delta.item.kind;
                // For a delete, we must look up the values in the old record.  They will not exist in
                // the new record.  The values must be null'd
                if (itemModOp === CHANGE_TYPES.DELETE) {
                    tasks.push(function(callback){
                        handleArrayDelete(delta, left, callback);
                    });
                } else {
                    tasks.push(function(callback){
                        handleArrayAdd(delta, right, callback);
                    });
                }

            }else {
                // The following are for individual object/attribute changes
                if (kind === CHANGE_TYPES.DELETE) {
                    tasks.push(function(callback){
                        handleObjectDelete(delta, left, callback);
                    });
                }else{
                    tasks.push(function(callback){
                        right.findValueByPath(delta.path, callback);
                    });
                }
            }
        });
        async.parallel(tasks, function(err, results){
            if (err){
                return next(err);
            }
            var diffValues = [];
            _.forEach(results, function(r){
                if (r) {
                    if (_.isArray(r)) {
                        diffValues = diffValues.concat(r);
                    } else {
                        diffValues.push(r);
                    }
                }
            });
            next(null, diffValues);
        })

    });
}

/**
 * Walks the values graph for the given path
 * @param path
 * @param values
 * @returns {*}
 */
function handleArrayDelete(delta, left, callback){
    var idx = delta.index;
    left.findValueByPath(delta.path, function(err, oldValue){
        var changedValue = null;
        if (err){
            return callback(err);
        }
        if (oldValue && _.isArray(oldValue.items)) {

            var oldArray = oldValue.items;
            // We must null out the values
            changedValue = _.cloneDeep(oldArray[idx]);
            _.forEach(changedValue.properties, function (valueObject) {
                valueObject.value = null;
            });

        }
        callback(null, changedValue);
    })
}

function handleArrayAdd(delta, right, callback){
    var idx = delta.index;
    right.findValueByPath(delta.path, function(err, changedValue){
        if (err){
            return callback(err);
        }

        if (changedValue && _.isArray(changedValue.items)) {
            changedValue = changedValue.items[idx]
        }
        callback(null, changedValue);
    });
}

function nullifyAttribute(attribute){
    if (attribute.type === FIELD_TYPES.OBJECT)
    {
        _.forEach(attribute.properties, function(a){
            nullifyAttribute(a);
        });
    }else if (attribute.type === FIELD_TYPES.ARRAY){
        _.forEach(attribute.items, function(a){
            nullifyAttribute(a);
        });
    }else{
        attribute.value = null;
    }
}

function handleObjectDelete(delta, left, callback){
    left.findValueByPath(delta.path, function(err, oldValue){
        var nullify = null;
        if (err){
            return callback(err);
        }
        if (oldValue) {
            oldValue = _.cloneDeep(oldValue);
            if (oldValue.type === FIELD_TYPES.ARRAY)
            {
                nullify = oldValue.items;

            }else if (oldValue.type === FIELD_TYPES.OBJECT)
            {
                nullify = oldValue.properties;
            }else{
                nullify = [oldValue];
            }
            if (nullify) {
                _.forEach(nullify, function (item) {
                    nullifyAttribute(item);
                });
            }

        }
        callback(null, nullify);
    });
}

module.exports = {
    computeChange: computeChange
}