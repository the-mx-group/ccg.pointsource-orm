var _ = require('lodash'),
    async = require('async'),
    util = require('util'),
    JSONPath = require('jsonpath-plus'),
    fs = require('fs'),
    ExpressionEngine = require('./expressionEngine');


function ReferenceNotMetError(message) {
    this.name = 'ReferenceNotMetError';
    this.message = message;
    this.stack = (new Error()).stack;
}
ReferenceNotMetError.prototype = new Error;

function canUpdate(depModel, doc){
    var updateable = true;
    if (depModel.upsertOn)
    {
        updateable = ExpressionEngine.evaluate(doc, depModel.upsertOn);
    }
    return updateable;
}

function canDelete(depModel, doc){
    var deleteable = false;
    if (depModel.deleteOn)
    {
        deleteable = ExpressionEngine.evaluate(doc, depModel.deleteOn);
    }
    return deleteable;
}

function populateFromBindings(sourceObj, targetObj, bindings){
    _.forEach(bindings, function(binding){
        var source = binding.source;
        var target = binding.target;
        var value = _.get(sourceObj, source);
        if (value && target)
        {
            _.set(targetObj, target, value);
            if (source != target)
            {
                delete target[source];
            }
        }
    })
}
/**
 * Resolves a reference to be used to enrich the passed in instanceDoc
 * @param instance
 * @param instanceDoc
 * @param ref
 * @param done
 * @returns {*}
 */
function resolveReference(instance, instanceDoc, ref, done){
    var modelName = ref.model;
    // Set up the keys into a query
    var query = {};
    _.forEach(ref.keys, function (target, source) {
        var value = _.get(instanceDoc,source);
        if (value) {
            _.set(query, target,value);
        }
    });

    if (_.isEmpty(query))
    {
        return done(new ReferenceNotMetError('Query key values do not exist'));
    }

    var refModel = instance.Model.getModel(modelName);
    if (refModel) {
        refModel.findOne(query, function (err, results) {

            if (err) {
                return done(err);
            }
            if (results.length === 0){
                return done(new ReferenceNotMetError(util.format('Record of type: %s, not found for query: %s', modelName, JSON.stringify(query))));
            }

            if (results.length > 1) {
                return done(new ReferenceNotMetError('Too many candidates'));
            }
            done(null, _.merge(results[0], instanceDoc));
        });
    }

}

function updateDependencies(instance, options, next) {
    if (next === undefined)
    {
        next = options;
        options = null;
    }
    options = options || {};

    var pkg = instance.Model.getPackage();
    var deps = pkg['dependencies'];
    if (!deps) {
        return next();
    }
    async.each(deps, function (dep, callback) {
        var depModelName = dep.model;
        var depModel = instance.Model.getModel(depModelName);
        if (!depModel)
        {
            return callback(util.format('Dependency model: %s, not found', depModelName));
        }

        instance.toJson(function(err, instanceDoc){
            if (err){
                return callback(err);
            }
            var refs = dep.$refs;
            async.each(refs, function (ref, callback) {
                resolveReference(instance, instanceDoc, ref, function(err, newDoc){
                    if (err){
                        return callback(err);
                    }
                    instanceDoc = newDoc;
                    callback();
                });
            }, function(err){
                if (err){
                    return callback(err);
                }
                // Resolve the bindings
                var bindings = dep.bindings;
                if (bindings)
                {
                    populateFromBindings(instanceDoc, instanceDoc, bindings);
                }
                // Go through the required fields
                if (canDelete(dep, instanceDoc)){
                    // Delete the dep record,
                    deleteRecord(depModel, instanceDoc, options, function(err){
                        if (err){
                            console.log('Error occurred deleting record, parent change applied...');
                        }
                        callback();
                    });
                }else if (canUpdate(dep, instanceDoc)){
                    depModel.upsert(instanceDoc, _.extend({}, options, {skipConversion : true}), function(err){
                        if (err){
                            console.log('Error occurred updating record, parent change applied...', err);
                        }
                        callback();
                    });
                }else{
                    callback();
                }
            });

        });
    }, next);
}

var deleteRecord = function(depModel, instanceDoc, options, next){
    depModel.build(instanceDoc, _.extend({}, options, {skipConversion : true}), function(err, instance){
        if (err){
            return next(err);
        }
        instance.delete(options, next);
    });
}

module.exports = {
    updateDependencies: updateDependencies
}