var objectDiff = require('deep-diff'),
    _ = require('lodash'),
    async = require('async'),
    util = require('util'),
    JSONPath = require('jsonpath-plus'),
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
        function (callback) {
            left.toJson(callback);
        },
        function (callback) {
            right.toJson(callback);
        }
    ], function (err, results) {
        if (err) {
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
                    tasks.push(function (callback) {
                        handleArrayDelete(delta, left, results[0], callback);
                    });
                } else {
                    tasks.push(function (callback) {
                        handleArrayAdd(delta, right, results[1], callback);
                    });
                }

            } else {
                // The following are for individual object/attribute changes
                if (kind === CHANGE_TYPES.DELETE) {
                    tasks.push(function (callback) {
                        handleObjectDelete(delta, results[0], left, callback);
                    });
                } else {
                    tasks.push(function (callback) {
                        findValueInInstance(delta.path, results[1], right, callback)
                    });
                }
            }
        });
        async.parallel(tasks, function (err, results) {
            if (err) {
                return next(err);
            }
            var diffValues = [];
            _.forEach(results, function (r) {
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
 * This is a special vistitor which uses the path in the actual json document and matches it against
 * the path in the instance attributes.  This handles dynamic jsonpath fields
 * @param path
 * @param json
 * @constructor
 */
function AttributeSelector(path, json){
    var currentPath = [];
    var foundAttribute = null;
    var jsonPathToMatch = null;
    try {
        jsonPathToMatch = JSONPath({json: json, path: path.join('.'), resultType: 'pointer'});
    }catch (e){

    }

    this.begin = function(a){
        var p = a.documentSelector || a.fieldPath;
        if (!_.isNil(p)) {
            currentPath.push(p);
        }
    }

    this.visit = function(a){
        var p = currentPath.join('.').replace(/\.\[/g, '[');
        try {
            var pointer = JSONPath({json: json, path: p, resultType: 'pointer'});
            if (_.isEqual(pointer,jsonPathToMatch))
            {
                foundAttribute = a;
                return false;
            }

        }catch (e){

        }
    };

    this.end = function(a){
        var p = a.documentSelector || a.fieldPath;
        if (!_.isNil(p)) {
            currentPath.pop();
        }
    }

    this.getAttribute = function(){
        return foundAttribute;
    }
}


function findValueInInstance(path, document, instance, next){
    var v = new AttributeSelector(path, document);
    instance.accept(v, -1, function(err){
        next(err, v.getAttribute());
    });
}


function findArrayElementForDelta(delta, instance, jsonValues, next){
    var path = delta.path;
    path.push(delta.index);
    findValueInInstance(path, jsonValues, instance, next);
}

/**
 * Walks the values graph for the given path
 * @param path
 * @param values
 * @returns {*}
 */
function handleArrayDelete(delta, left, leftJson, callback) {
    findArrayElementForDelta(delta, left, leftJson, function(err, oldValue){
        if (oldValue)
        {
            oldValue = _.cloneDeep(oldValue);
            _.forEach(oldValue.properties, function (valueObject) {
                valueObject.value = null;
            });
        }
        callback(null, oldValue);
    })
}

function handleArrayAdd(delta, right, rightJson, callback) {
    findArrayElementForDelta(delta, right, rightJson, callback);
}

function nullifyAttribute(attribute) {
    if (attribute.type === FIELD_TYPES.OBJECT) {
        _.forEach(attribute.properties, function (a) {
            nullifyAttribute(a);
        });
    } else if (attribute.type === FIELD_TYPES.ARRAY) {
        _.forEach(attribute.items, function (a) {
            nullifyAttribute(a);
        });
    } else {
        attribute.value = null;
    }
}

function handleObjectDelete(delta, instance, jsonValues, callback) {
    findValueInInstance(delta.path, instance, jsonValues, function (err, oldValue) {
        var nullify = null;
        if (err) {
            return callback(err);
        }
        if (oldValue) {
            oldValue = _.cloneDeep(oldValue);
            if (oldValue.type === FIELD_TYPES.ARRAY) {
                nullify = oldValue.items;

            } else if (oldValue.type === FIELD_TYPES.OBJECT) {
                nullify = oldValue.properties;
            } else {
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